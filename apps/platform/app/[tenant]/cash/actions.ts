"use server";

import { createClient } from "@mango/db/platform-server";
import type { CloseRequest } from "@/lib/cash-close";
import { isEntryVoided } from "@/lib/cash-data";
import {
  recordEntry,
  type Entry,
  type EntryKind,
  type RecordAnswer,
} from "@/lib/cash-requests";
import { asCashDb, cashCall, type CashAnswer } from "@/lib/cash-save";
import { requireMembership } from "@/lib/session";

/**
 * The Cash page's writes, each as the signed-in member through the cash
 * functions (supabase/migrations 20270101001500, …1700, …1900), which check
 * the role, the day and every figure themselves. Nothing here works out an
 * amount. The page reads itself again (router.refresh()), so nothing is
 * revalidated here: a form that is still open keeps what was typed.
 */
async function open(slug: string) {
  const { membership } = await requireMembership(slug);
  return { db: asCashDb(await createClient()), tenantId: membership.tenant.id };
}

export async function recordCashEntry(
  slug: string,
  entry: Entry,
): Promise<RecordAnswer> {
  const { db, tenantId } = await open(slug);
  return recordEntry(db, tenantId, entry, (kind, id) =>
    isEntryVoided(tenantId, kind, id),
  );
}

export async function voidCashEntry(
  slug: string,
  kind: EntryKind,
  id: string,
  reason: string,
): Promise<CashAnswer> {
  const { db, tenantId } = await open(slug);
  return kind === "expense"
    ? cashCall(db, "void_cash_expense", {
        p_tenant_id: tenantId,
        p_expense_id: id,
        p_reason: reason,
      })
    : cashCall(db, "void_cash_collection", {
        p_tenant_id: tenantId,
        p_collection_id: id,
        p_reason: reason,
      });
}

export async function closeDay(
  slug: string,
  request: CloseRequest,
): Promise<CashAnswer> {
  const { db, tenantId } = await open(slug);
  return cashCall(db, "close_cash", {
    p_tenant_id: tenantId,
    p_close: request,
  });
}

export async function reopenDay(
  slug: string,
  closeId: string,
  reason: string,
): Promise<CashAnswer> {
  const { db, tenantId } = await open(slug);
  return cashCall(db, "reopen_cash_close", {
    p_tenant_id: tenantId,
    p_close_id: closeId,
    p_reason: reason,
  });
}
