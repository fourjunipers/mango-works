import "server-only";
import type { createClient } from "@mango/db/platform-server";
import {
  moneyKey,
  type DeleteAnswer,
  type DeleteRead,
  type DeleteRefusal,
  type Listed,
} from "./customer-delete";
import { pageReadReason, writeReasonOfError } from "./customer-write";
import { filesConfig } from "./files/config";
import type { FilesDb } from "./files/connect";
import { filesStillToDelete, inDriveCount, recordFiles } from "./files/delete";
import type { OrderStatus } from "./order-view";

/**
 * The delete page's read and its one write, as the signed-in member (the
 * database checks the role again). As in customer-merge-data.ts, a refusal
 * or an error is an answer, never thrown, and only an error's code is logged.
 */
type Client = Awaited<ReturnType<typeof createClient>>;

/** The customer, in the caller's own shop, with how many orders name them. */
export async function readDeleteCustomer(
  db: Client,
  tenantId: string,
  id: string,
): Promise<DeleteRead> {
  const [found, photos, counted] = await Promise.all([
    db
      .from("customers")
      .select("id, full_name, updated_at, do_not_rent, archived_at, merged_into_id, anonymised_at")
      .eq("tenant_id", tenantId)
      .eq("id", id),
    filesConfig() ? recordFiles(db as unknown as FilesDb, tenantId, "customer", id) : null,
    db
      .from("orders")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId)
      .eq("customer_id", id),
  ]);
  if (found.error) return { ok: false, reason: pageReadReason(found.error, "delete: read") };
  const row = found.data[0];
  if (!row) return { ok: false, reason: "not_found" };
  if (row.merged_into_id) return { ok: false, reason: "merged", mergedInto: row.merged_into_id };
  if (row.anonymised_at) return { ok: false, reason: "anonymised" };
  // A head request's error can come with no code: no count is no page.
  if (counted.error || counted.count === null) {
    console.error("customer call failed", "delete: orders", counted.error?.code ?? "");
    return { ok: false, reason: "read_failed" };
  }
  if (photos && !photos.ok) {
    console.error("customer call failed", "delete: photos");
    return { ok: false, reason: "read_failed" };
  }
  return {
    ok: true,
    customer: {
      id: row.id,
      name: row.full_name,
      updatedAt: row.updated_at,
      doNotRent: row.do_not_rent,
      archived: row.archived_at !== null,
      orders: counted.count,
      ...(photos ? { photos: inDriveCount(photos.files) } : {}),
    },
  };
}

/** Whether this customer of the shop was deleted. One that can't be read: not said. */
export async function wasDeleted(db: Client, tenantId: string, id: string): Promise<boolean> {
  const { data, error } = await db
    .from("customers")
    .select("anonymised_at")
    .eq("tenant_id", tenantId)
    .eq("id", id);
  if (error) {
    console.error("customer call failed", "deleted: read", error.code ?? "");
    return false;
  }
  return !!data[0]?.anonymised_at;
}

/** How many photos of a deleted customer still wait for Google Drive; null when it can't be read. */
export async function photosOnTheirWay(db: Client, tenantId: string, id: string): Promise<number | null> {
  if (!filesConfig()) return 0;
  const waiting = await filesStillToDelete(db as unknown as FilesDb, tenantId);
  return waiting.ok
    ? waiting.files.filter((f) => f.recordKind === "customer" && f.recordId === id.toLowerCase()).length
    : null;
}

/** order_state()'s words as the order page has them: `new` is a hold. */
const statuses: Readonly<Record<string, OrderStatus>> = {
  new: "held",
  draft: "draft",
  requested: "requested",
  reserved: "reserved",
  picked_up: "picked_up",
  mixed: "mixed",
};

type Raw = Record<string, unknown>;
const isAmount = (value: unknown): value is number => Number.isSafeInteger(value);
const isCurrency = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Z]{3}$/.test(value);

/** The orders an answer names, or null when one of them couldn't be shown. */
function listed<T>(answer: Raw, more: (order: Raw) => T | null): Listed<{ id: string; number: number } & T> | null {
  const { count, orders } = answer;
  if (!isAmount(count) || !Array.isArray(orders) || orders.length === 0) return null;
  const rows = [];
  for (const order of orders as Raw[]) {
    const rest = more(order);
    if (typeof order.id !== "string" || !isAmount(order.number) || rest === null) return null;
    rows.push({ id: order.id, number: order.number, ...rest });
  }
  return { count, orders: rows };
}

function refusalOf(answer: Raw): DeleteRefusal {
  const { reason } = answer;
  switch (reason) {
    case "not_found":
    case "anonymised":
    case "stale":
      return { ok: false, reason };
    case "merged":
      return {
        ok: false,
        reason,
        ...(typeof answer.merged_into === "string" ? { mergedInto: answer.merged_into } : {}),
      };
    case "has_open_orders": {
      const open = listed(answer, (o) => ({ status: statuses[String(o.state)] ?? null }));
      if (open) return { ok: false, reason, open };
      break;
    }
    case "deposit_held": {
      const deposits = listed(answer, (o) =>
        isCurrency(o.currency) && isAmount(o.deposit_held) && isAmount(o.holds_open)
          ? { currency: o.currency, deposit: o.deposit_held, hold: o.holds_open }
          : null,
      );
      if (deposits) return { ok: false, reason, deposits };
      break;
    }
    case "money_open": {
      const money = listed(answer, (o) =>
        isCurrency(o.currency) && isAmount(o.owed) && isAmount(o.credit)
          ? { currency: o.currency, owed: o.owed, credit: o.credit }
          : null,
      );
      if (money) return { ok: false, reason, money };
      break;
    }
  }
  // Refused all the same, with nothing written, for something that has no
  // words here or orders that couldn't be shown.
  console.error("customer call failed", "anonymise_customer", "unknown refusal");
  return { ok: false, reason: "server_error" };
}

export type DeleteRequest = {
  customerId: string;
  /** What the page showed, exactly as the database sent it. */
  expectedUpdatedAt: string;
  /** moneyKey() of the orders shown, when "Delete anyway" was ticked for them. */
  accepted: string | null;
};

/**
 * Deletes the customer. The database is first asked with no money
 * acknowledged, so it says what is owed or in credit now; only when that is
 * exactly what was shown and ticked is it asked again with the tick.
 */
export async function sendDelete(
  db: Client,
  tenantId: string,
  { customerId, expectedUpdatedAt, accepted }: DeleteRequest,
): Promise<DeleteAnswer> {
  const ask = async (acknowledge: boolean): Promise<DeleteAnswer> => {
    const { data, error } = await db.rpc("anonymise_customer", {
      p_tenant_id: tenantId,
      p_request: {
        customer_id: customerId,
        expected_updated_at: expectedUpdatedAt,
        acknowledge_money: acknowledge,
      },
    });
    if (error) {
      const reason = writeReasonOfError(error, "anonymise_customer");
      return { ok: false, reason: reason === "reason_needed" ? "server_error" : reason };
    }
    const answer = data as Raw | null;
    // Not what anonymise_customer() answers: something else did, so it is not known.
    if (typeof answer?.ok !== "boolean") return { ok: false, reason: "no_answer" };
    if (!answer.ok) return refusalOf(answer);
    const { files_left: left } = answer;
    if (!filesConfig() || left === 0) return { ok: true };
    return { ok: true, filesLeft: isAmount(left) && left > 0 ? left : null };
  };
  const first = await ask(false);
  if (first.ok || !first.money) return first;
  return moneyKey(first.money) === accepted ? ask(true) : first;
}
