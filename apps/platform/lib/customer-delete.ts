/**
 * Deleting a customer (customer profiles PR 7): the answers of
 * platform.anonymise_customer() (migration 20270101002900) as the page shows
 * them. Pure: nothing here reads or writes.
 */
import { unsureAfterLost } from "./customer-write";
import type { OrderStatus } from "./order-view";

/** The customer as the page shows them. */
export type DeleteCustomer = {
  id: string;
  name: string;
  /** As the database sent it: text, never a Date. */
  updatedAt: string;
  doNotRent: boolean;
  archived: boolean;
  /** Every order that names them, drafts and archived ones too. */
  orders: number;
  /** Document photos in Drive, which go too. Missing while file storage is off for the site: nothing of it shows. */
  photos?: number;
};

/** Why a customer was not deleted, each with its words (Customers.delete.refusal). */
export const deleteReasons = [
  "not_allowed",
  "not_available",
  "not_found",
  "merged",
  "anonymised",
  "stale",
  "invalid",
  "try_again",
  "has_open_orders",
  "deposit_held",
  "money_open",
  "server_error",
  "no_answer",
  /** The page's own read failed: it knows nothing of a delete. */
  "read_failed",
] as const;
export type DeleteReason = (typeof deleteReasons)[number];

type Numbered = { id: string; number: number };
/** A state this app has no name for is null: the order is open all the same. */
export type OpenOrder = Numbered & { status: OrderStatus | null };
/** Amounts are minor units of the order's own currency. */
export type DepositOrder = Numbered & { currency: string; deposit: number; hold: number };
export type MoneyOrder = Numbered & { currency: string; owed: number; credit: number };
/** At most 50 orders, and how many there are. */
export type Listed<T> = { count: number; orders: T[] };

export type DeleteRefusal = {
  ok: false;
  reason: DeleteReason;
  /** With `merged`: the customer to open. */
  mergedInto?: string;
  /** With `has_open_orders`, `deposit_held` and `money_open`. */
  open?: Listed<OpenOrder>;
  deposits?: Listed<DepositOrder>;
  money?: Listed<MoneyOrder>;
  /** With `money_open`: not what was shown before. */
  changed?: true;
  /** An earlier press got no answer, and this one doesn't settle it. */
  unsure?: true;
};
/** `filesLeft`: photos that wait to be deleted from the shop's Google Drive; null: not known. */
export type DeleteAnswer = { ok: true; filesLeft?: number | null } | DeleteRefusal;
export type DeleteRead = { ok: true; customer: DeleteCustomer } | DeleteRefusal;

/** What "Delete anyway" was ticked for: these orders, these amounts, this many. */
export const moneyKey = ({ count, orders }: Listed<MoneyOrder>): string =>
  JSON.stringify([count, ...orders.map((o) => [o.id, o.currency, o.owed, o.credit])]);

/** What the database says only after it has read the customer, not deleted, under its lock. */
const definite: readonly DeleteReason[] = [
  "not_found",
  "merged",
  "stale",
  "has_open_orders",
  "deposit_held",
  "money_open",
];

/**
 * An answer as it may be told. `lost`: an earlier press got no answer. Then
 * "deleted already" means that it is done, and what isn't definite is unsure.
 */
export const afterLostDelete = (answer: DeleteRefusal, lost: boolean): DeleteAnswer =>
  lost && answer.reason === "anonymised"
    ? { ok: true }
    : unsureAfterLost(answer, lost, definite);
