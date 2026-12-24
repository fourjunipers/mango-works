import { createHash } from "node:crypto";
import type { FilesConfig } from "./config";
import type { FilesDb } from "./connect";
import type { Fetch } from "./google";
import { driveFor } from "./session";
import { FILE_MIMES, extensionOf, sniff, type FileMime } from "./sniff";
import { FILE_CONTENT_POLICY } from "../security-headers";
import { isOrderTryAgain } from "../try-again";

/**
 * Opening one file (the building plan, revision 2, section 3, "Opening a
 * file"). One request: open_file() as the person, with the secret, checks
 * the role and writes the log line BEFORE Drive is asked; then our server
 * gets the file from Drive and passes it on whole.
 *
 * What comes out is only what went in: the bytes must have the size and the
 * checksum the row was made ready with, and be of the type the row says, by
 * their own first bytes. Our own type and name are used, never Drive's.
 */
export type Opened =
  | {
      ok: true;
      bytes: Uint8Array;
      mime: FileMime;
      /** Our own name for it: its type and extension, no personal data. */
      name: string;
      /** "Identity documents and their previews are always sent no-store." */
      identityDocument: boolean;
    }
  | {
      ok: false;
      reason:
        | "not_allowed"
        | "not_found"
        | "not_connected"
        /** Drive has no such file any more, or it is not the file we sent. */
        | "not_in_drive"
        | "no_answer"
        | "try_again"
        | "failed";
    };

export async function openFile(
  config: FilesConfig,
  fetcher: Fetch,
  memberDb: FilesDb,
  { tenantId, fileId }: { tenantId: string; fileId: string },
): Promise<Opened> {
  const { data, error } = await memberDb.rpc("open_file", {
    p_secret: config.dbSecret,
    p_tenant_id: tenantId,
    p_file_id: fileId,
  });
  // The log line could not be written, or anything else: no file comes out.
  if (error) return { ok: false, reason: isOrderTryAgain(error) ? "try_again" : "failed" };
  const row = (data ?? {}) as Record<string, unknown>;
  if (row.ok !== true) {
    if (row.reason === "not_allowed" || row.reason === "not_found" || row.reason === "not_connected")
      return { ok: false, reason: row.reason };
    return { ok: false, reason: "failed" };
  }
  const mime = FILE_MIMES.find((m) => m === row.mime);
  if (
    typeof row.drive_file_id !== "string" ||
    typeof row.token !== "string" ||
    typeof row.file_type !== "string" ||
    typeof row.sha256 !== "string" ||
    typeof row.size !== "number" ||
    !mime
  )
    return { ok: false, reason: "failed" };

  const session = await driveFor(config, fetcher, tenantId, row.token);
  if (!session.ok) return { ok: false, reason: session.reason === "no_answer" ? "no_answer" : "not_connected" };
  // Never more than the row's size is read: a larger file is not the one we sent.
  const got = await session.api.download(row.drive_file_id, row.size);
  if (!got.ok)
    return { ok: false, reason: got.reason === "not_found" || got.reason === "too_big" ? "not_in_drive" : "no_answer" };

  const bytes = got.value;
  if (
    bytes.length !== row.size ||
    createHash("sha256").update(bytes).digest("hex") !== row.sha256 ||
    sniff(bytes) !== mime
  )
    return { ok: false, reason: "not_in_drive" };

  return {
    ok: true,
    bytes,
    mime,
    name: `${row.file_type.replaceAll("_", "-")}.${extensionOf(mime)}`,
    identityDocument: row.record_kind === "customer",
  };
}

/**
 * The headers a file is sent with: our own type, never sniffed, never run,
 * never framed by another site. No file is kept by a browser or anything
 * between, a receipt as little as a passport: signing out does not clear a
 * browser's store, so a kept copy would outlive the person's right to see
 * it (the review of 24 Dec 2026). When signing out clears the store, a
 * receipt may be kept for a day again.
 */
export function fileHeaders(opened: { mime: FileMime; name: string; identityDocument: boolean; bytes: Uint8Array }) {
  return {
    "content-type": opened.mime,
    "content-length": String(opened.bytes.length),
    "content-disposition": `inline; filename="${opened.name}"`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": FILE_CONTENT_POLICY,
    "cross-origin-resource-policy": "same-origin",
    "referrer-policy": "no-referrer",
    "x-robots-tag": "noindex",
  };
}
