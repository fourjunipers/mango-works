import "server-only";
import { createClient } from "@mango/db/platform-server";
import { canSeeCustomers, reasonOfError, type CustomerRefusal } from "@/lib/customers";
import type { Role } from "@/lib/roles";
import { filesConfig } from "./config";
import { lockPassportNumber, readPassportNumber, sameAsStored } from "./passport-number";

/**
 * The passport number between the database, which only ever holds it locked,
 * and the customer's pages. The browser gets the plain number, on the pages
 * that show it and only for owner, manager and staff; the stored text never
 * leaves our server. While file storage is off for the site the column isn't
 * even read. Nothing here logs a number or puts one into an answer that
 * isn't its page's own.
 */
type Client = Awaited<ReturnType<typeof createClient>>;

export type ShownNumber = {
  /** Null: none, or it can't be read. */
  number: string | null;
  /** "Can't be read, type it again." */
  unreadable: boolean;
};

/** A stored text as a page shows it. */
export function shownNumber(tenantId: string, stored: string | null): ShownNumber {
  const config = filesConfig();
  if (stored === null) return { number: null, unreadable: false };
  const read = config ? readPassportNumber(config.keys, tenantId, stored) : null;
  return read?.ok ? { number: read.number, unreadable: false } : { number: null, unreadable: true };
}

async function storedNumber(
  db: Client,
  tenantId: string,
  customerId: string,
): Promise<{ ok: true; stored: string | null } | CustomerRefusal> {
  const { data, error } = await db
    .from("customers")
    .select("id, passport_number")
    .eq("tenant_id", tenantId)
    .eq("id", customerId);
  if (error) return { ok: false, reason: reasonOfError(error, "passport number") };
  const row = data[0];
  return row ? { ok: true, stored: row.passport_number } : { ok: false, reason: "not_found" };
}

/** For the customer's page and its form. Null: nothing of it shows. "failed" is never "none". */
export async function customerNumber(
  { role, tenant }: { role: Role; tenant: { id: string } },
  customerId: string,
): Promise<ShownNumber | "failed" | null> {
  if (!filesConfig() || !canSeeCustomers(role)) return null;
  const read = await storedNumber(await createClient(), tenant.id, customerId);
  return read.ok ? shownNumber(tenant.id, read.stored) : "failed";
}

/**
 * What was typed, as save_customer() takes it: "Only a different one is
 * passed on." `customerId`: the customer edited; none for a new one.
 * The save names the form's copy (updated_at), so a number stored between
 * this read and the save makes it stale and is never replaced unseen.
 */
export async function numberToSave(
  db: Client,
  tenantId: string,
  customerId: string | undefined,
  typed: string,
): Promise<{ ok: true; field: { passport_number?: string | null } } | CustomerRefusal> {
  const config = filesConfig();
  // Switched off since the form was opened: said, never dropped in silence.
  if (!config) return { ok: false, reason: "not_available" };
  const locked = lockPassportNumber(config.keys, tenantId, typed);
  if (!locked.ok && locked.reason !== "empty") return { ok: false, reason: "invalid" };
  let stored: string | null = null;
  if (customerId) {
    const read = await storedNumber(db, tenantId, customerId);
    if (!read.ok) return read;
    stored = read.stored;
  }
  if (sameAsStored(config.keys, tenantId, stored, typed)) return { ok: true, field: {} };
  if (locked.ok) return { ok: true, field: { passport_number: locked.stored } };
  // Emptied: cleared, unless it can't be read. Then the field was empty all along.
  return { ok: true, field: shownNumber(tenantId, stored).unreadable ? {} : { passport_number: null } };
}
