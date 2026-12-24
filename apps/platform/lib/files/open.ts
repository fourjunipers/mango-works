import { createHash } from "node:crypto";
import type { FilesConfig } from "./config";
import type { FilesDb } from "./connect";
import { withDeadline } from "./deadline";
import type { Fetch } from "./google";
import { askTopFolder, driveFor } from "./session";
import { seenInDrive } from "./upload";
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
 *
 * A file that turns out to be gone, or to be another one, is marked so on its
 * row ("This file is no longer in Google Drive"), by the same rules as
 * everywhere: Drive is asked about it, and a 404 is believed only with the
 * answer of the top folder it was sent under.
 */
const OPEN_BUDGET_MS = 20_000;

export type Opened =
  | {
      ok: true;
      bytes: Uint8Array;
      mime: FileMime;
      /** Our own name for it: its type and extension, no personal data. */
      name: string;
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
  serverDb: FilesDb,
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

  const session = await driveFor(config, withDeadline(fetcher, Date.now() + OPEN_BUDGET_MS), tenantId, row.token);
  if (!session.ok) return { ok: false, reason: session.reason === "no_answer" ? "no_answer" : "not_connected" };
  const { api } = session;
  const driveFileId = row.drive_file_id;
  const rootFolderId = typeof row.root_folder_id === "string" ? row.root_folder_id : null;
  const notInDrive = async (): Promise<Opened> => {
    const held = await api.get(driveFileId);
    const seen = held.ok
      ? seenInDrive(held.value)
      : held.reason === "not_found" && (await askTopFolder(api, rootFolderId)) === "readable"
        ? { p_outcome: "not_there", p_readable_root: rootFolderId }
        : null;
    // Only a mark: if it can't be written now, the next opening writes it.
    if (seen) await serverDb.rpc("finish_upload", { p_secret: config.dbSecret, p_file_id: fileId, ...seen });
    return { ok: false, reason: "not_in_drive" };
  };
  // Never more than the row's size is read: a larger file is not the one we sent.
  const got = await api.download(driveFileId, row.size);
  if (!got.ok) return got.reason === "not_found" || got.reason === "too_big" ? notInDrive() : { ok: false, reason: "no_answer" };

  const bytes = got.value;
  if (
    bytes.length !== row.size ||
    createHash("sha256").update(bytes).digest("hex") !== row.sha256 ||
    sniff(bytes) !== mime
  )
    return notInDrive();

  return {
    ok: true,
    bytes,
    mime,
    name: `${row.file_type.replaceAll("_", "-")}.${extensionOf(mime)}`,
  };
}

/**
 * The headers a file is sent with: our own type, never sniffed, never run,
 * never framed by another site. "Identity documents and their previews are
 * always sent no-store": no file is kept by a browser or anything between.
 * Signing out does not clear a browser's store, so a kept copy would outlive
 * the person's right to see it (the review of 24 Dec 2026).
 */
export function fileHeaders(opened: { mime: FileMime; name: string; bytes: Uint8Array }) {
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
