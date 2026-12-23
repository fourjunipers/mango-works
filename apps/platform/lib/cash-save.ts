import { previewFrom, type PreviewRead } from "./cash-close";
import { isOrderTryAgain } from "./try-again";

/**
 * Every call to the cash close's functions, as the signed-in member: the
 * database judges who, when and how much, and its answer is passed on as it
 * is. A lock not had in time (55P03, 57014) or a deadlock Postgres broke
 * (40P01) is `try_again`: nothing was written and the same request, with the
 * same key, may be sent again (root CLAUDE.md › Lock order, the cash close).
 */
export type CashFunction =
  | "cash_close_preview"
  | "record_cash_expense"
  | "void_cash_expense"
  | "record_cash_collection"
  | "void_cash_collection"
  | "close_cash"
  | "reopen_cash_close";

/** A signed-in member's client on the platform schema. */
export type CashDb = {
  rpc(
    fn: CashFunction,
    args: Record<string, unknown>,
  ): PromiseLike<{
    data: unknown;
    error: { code?: string; message: string } | null;
  }>;
};

/** The typed client, asked by a function's name (as lib/order-calls.ts does). */
export const asCashDb = (client: object) => client as CashDb;

export type CashAnswer =
  | ({ ok: true } & Record<string, unknown>)
  | ({ ok: false; reason: string } & Record<string, unknown>);

/**
 * The database does not have the function, table or column yet: this screen
 * is deployed before its migrations.
 */
const NOT_THERE: readonly string[] = [
  "PGRST202",
  "PGRST205",
  "42883",
  "42P01",
  "42703",
];
export function isNotThere(
  error: { code?: string } | null | undefined,
): boolean {
  return !!error?.code && NOT_THERE.includes(error.code);
}

export async function cashCall(
  db: CashDb,
  fn: CashFunction,
  args: Record<string, unknown>,
): Promise<CashAnswer> {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    if (isOrderTryAgain(error)) return { ok: false, reason: "try_again" };
    if (isNotThere(error)) return { ok: false, reason: "unavailable" };
    // Refused as not a valid request; a malformed id or number likewise.
    if (["22023", "22P02", "22003"].includes(error.code ?? ""))
      return { ok: false, reason: "invalid_request" };
    // No code: the call never came back, so it may have been saved.
    if (!error.code) return { ok: false, reason: "no_answer" };
    console.error("cash function error", fn, error.code);
    return { ok: false, reason: "failed" };
  }
  return typeof (data as CashAnswer | null)?.ok === "boolean"
    ? (data as CashAnswer)
    : { ok: false, reason: "failed" };
}

/** What a location's close would count now. Reads only. */
export async function readPreview(
  db: CashDb,
  tenantId: string,
  locationId: string,
): Promise<PreviewRead> {
  const { data, error } = await db.rpc("cash_close_preview", {
    p_tenant_id: tenantId,
    p_location_id: locationId,
  });
  if (isNotThere(error)) return { kind: "unavailable" };
  if (error) {
    console.error("cash_close_preview error", error.code);
    return { kind: "failed" };
  }
  return previewFrom(data);
}
