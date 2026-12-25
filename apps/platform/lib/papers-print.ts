import "server-only";
import { z } from "zod";
import type { createClient } from "@mango/db/platform-server";

/**
 * Original or COPY, as mark_printed() of papers part 1.3 answers it.
 *
 * NOT YET TRIED ON THE DATABASE (25 Dec 2026): written from the list of
 * functions (documents-and-emails.md part 1.3), tested against made-up
 * answers. Until that migration is in, the function isn't there: the answer
 * is "not_there" and a paper prints as it did before.
 */
type Client = Awaited<ReturnType<typeof createClient>>;

export type PrintAs = "original" | "copy" | "canceled";
export type PrintAnswer = PrintAs | "not_there" | "not_found" | "failed";

/** What the API says of a function that isn't there. */
export const notThere = (error: { code?: string }) =>
  error.code === "PGRST202" || error.code === "42883";

const said = z.object({ ok: z.literal(true), print: z.enum(["original", "copy", "canceled"]) });

/** `again`: "Print the original again" (the printer jammed), owner and manager. */
export async function markPrinted(
  db: Client,
  tenantId: string,
  id: string,
  again = false,
): Promise<PrintAnswer> {
  const { data, error } = await db.rpc(
    "mark_printed" as never,
    { p_tenant_id: tenantId, p_document_id: id, p_original_again: again } as never,
  );
  if (error) {
    if (notThere(error)) return "not_there";
    console.error("papers failed", "mark_printed", error.code ?? "");
    return "failed";
  }
  const yes = said.safeParse(data);
  if (yes.success) return yes.data.print;
  if ((data as { ok?: unknown } | null)?.ok === false) return "not_found";
  console.error("papers failed", "mark_printed", "answer");
  return "failed";
}
