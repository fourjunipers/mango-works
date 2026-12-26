import { createHash } from "node:crypto";
import type { FilesConfig } from "./config";
import type { FilesDb } from "./connect";
import { dbWithDeadline, withDeadline } from "./deadline";
import { saysAll, type Drive, type DriveFile } from "./drive";
import type { Fetch } from "./google";
import { afterRemoval404, askTopFolder, driveFor, withItsFolders } from "./session";
import { MAX_FILE_BYTES, carriesCameraData, extensionOf, sniff, type FileMime } from "./sniff";
import { runDriveChecks } from "./work";
import { isOrderTryAgain } from "../try-again";

/**
 * Sending one photo to the shop's own Drive (the building plan, revision 2,
 * section 3, "Sending a photo"). The bytes are in this request's memory
 * only: never in a table, a log, an error or a cache.
 *
 * 1. What the file is, from its first bytes; its size; its checksum. A
 *    picture that still carries camera data (EXIF, XMP) is refused: our page
 *    redraws every photo, so the place where it was taken never gets here.
 * 2. start_upload(), as the person, with the secret: the role, the record,
 *    the row (or the row of the same photo), the sealed token, the folder.
 * 3. Google reserves an id; it is noted on the row BEFORE sending, and the
 *    file is always sent with the id that stands.
 * 4. One request to Drive; the same answer says what Drive now holds. The
 *    file's folder and the top folder are asked whether they are in the bin
 *    (withItsFolders): the file's own answer is late there.
 * 5. finish_upload() makes it ready, or "to delete" if a check fails, and
 *    then our server removes it from Drive at once.
 *
 * A lost answer, a silent Google or a full Drive leaves the row "uploading":
 * the next opening of the page, "Check now" or the timer finishes it by
 * asking Drive (work.ts). Nothing is marked failed here.
 *
 * One deadline for all of it (SEND_BUDGET_MS), as the hourly run has: every
 * call to Google and to the database is cut off at it, the check of the
 * connection and a second round included. The host cuts a page's request
 * after a while, and then nobody is told anything.
 */
/** How long one send may take, everything in it together. */
export const SEND_BUDGET_MS = 20_000;

/** What a file can hang on. One kind today; the database names it on every row. */
export type RecordKind = "customer";

export type Sending = {
  tenantId: string;
  recordKind: RecordKind;
  recordId: string;
  fileType: string;
  bytes: Uint8Array;
  /** SHA-256 (hex) of the original photo, worked out in the browser. */
  fingerprint: string;
};

export type Sent =
  | { ok: true; fileId: string }
  | { ok: false; reason: "customer_merged"; customerId: string; customerName: string | null; fileId?: undefined }
  | {
      ok: false;
      reason:
        /** Not one of our four kinds of file, empty, or more than 4 MB. */
        | "not_a_photo"
        | "too_big"
        /** A picture that still carries EXIF or XMP: our page redraws every photo, so it is not from our page. */
        | "not_redrawn"
        | "bad_input"
        | "not_allowed"
        | "not_found"
        | "customer_deleted"
        | "not_connected"
        /** The shop's Drive has no room. */
        | "drive_full"
        /** Drive did not answer, or its answer was lost: "This photo didn't arrive." */
        | "no_answer"
        /** Drive holds something else than what was sent: removed again. */
        | "checks_failed"
        /** The photo was deleted while it was being sent: removed from Drive again. */
        | "deleted"
        | "try_again"
        | "failed";
      /** The row, when one was written: the page shows it as "being checked". */
      fileId?: string;
      /** The row is still "being checked": the photo may have arrived, so the page never says "didn't arrive". */
      checking?: true;
    };

type Row = Record<string, unknown>;
const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);

const fileName = (fileType: string, mime: FileMime, now = new Date()) =>
  // Date and type; no personal data.
  `${now.toISOString().slice(0, 10)} ${fileType.replaceAll("_", " ")}.${extensionOf(mime)}`;

/**
 * What Drive holds, as finish_upload() wants it. The database judges it
 * against the folder noted on the file's row; an answer without a size, a
 * checksum, the folders, a type or "in the bin?" is "no answer yet" there, and changes
 * nothing (an empty list and an empty type are how drive.ts hands on what
 * Drive left out).
 */
export const seenInDrive = (file: DriveFile) => ({
  p_outcome: "there",
  p_size: file.size,
  p_sha256: file.sha256,
  p_parents: file.parents,
  p_mime: file.mimeType,
  p_trashed: file.trashed,
});

/**
 * A row that became "to delete" at its finish: removed from Drive now, and
 * the row told. A removal that fails leaves it listed under "Still to
 * delete"; the timer tries again. True only when the row is closed: the
 * database keeps a row that was sent less than 5 minutes ago listed, because
 * a send may still arrive (the building plan, section 9).
 */
export async function removeNow(
  config: FilesConfig,
  serverDb: FilesDb,
  api: Drive,
  fileId: string,
  driveFileId: string,
  rootFolderId?: string | null,
): Promise<boolean> {
  const removed = await api.remove(driveFileId);
  const outcome = removed.ok
    ? { p_outcome: "gone" }
    : removed.reason === "not_found"
      ? // 404: believed only with the answer of the top folder this file was sent under.
        await afterRemoval404(api, rootFolderId)
      : { p_outcome: "still_there", p_problem: removed.reason === "no_answer" ? "no_answer" : "refused" };
  const told = await serverDb.rpc("finish_delete", { p_secret: config.dbSecret, p_file_id: fileId, ...outcome });
  // The database closes a row only 5 minutes after its last send: until
  // then it stays listed, whatever Drive said.
  return !told.error && ((told.data ?? {}) as Row).state === "deleted";
}

export async function sendFile(
  config: FilesConfig,
  fetcher: Fetch,
  asMember: FilesDb,
  asServer: FilesDb,
  sending: Sending,
  /** `until`: the deadline, as a time. The route counts from the moment it was asked. */
  { until = Date.now() + SEND_BUDGET_MS }: { until?: number } = {},
): Promise<Sent> {
  const capped = withDeadline(fetcher, until);
  const memberDb = dbWithDeadline(asMember, until);
  const serverDb = dbWithDeadline(asServer, until);
  const { bytes } = sending;
  if (bytes.length === 0) return { ok: false, reason: "not_a_photo" };
  if (bytes.length > MAX_FILE_BYTES) return { ok: false, reason: "too_big" };
  const mime = sniff(bytes);
  if (!mime) return { ok: false, reason: "not_a_photo" };
  // "The place where it was taken never reaches Drive."
  if (carriesCameraData(bytes, mime)) return { ok: false, reason: "not_redrawn" };
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return sendBytes(config, capped, serverDb, {
    tenantId: sending.tenantId,
    bytes,
    mime,
    name: fileName(sending.fileType, mime),
    until,
    start: () =>
      memberDb.rpc("start_upload", {
        p_secret: config.dbSecret,
        p_tenant_id: sending.tenantId,
        p_record_kind: sending.recordKind,
        p_record_id: sending.recordId,
        p_file_type: sending.fileType,
        p_mime: mime,
        p_size: bytes.length,
        p_sha256: sha256,
        p_fingerprint: sending.fingerprint,
      }),
  });
}

/**
 * Steps 2 to 5 of a send, for whatever is sent: a photo (sendFile) or the
 * copy of a signed agreement (agreement-copy.ts). `start` writes or finds
 * the row and answers as start_upload() does; it is asked again in each
 * round. `capped` and `serverDb` are cut off at `until` already.
 */
export async function sendBytes(
  config: FilesConfig,
  capped: Fetch,
  serverDb: FilesDb,
  {
    tenantId,
    bytes,
    mime,
    name,
    until,
    start,
  }: { tenantId: string; bytes: Uint8Array; mime: FileMime; name: string; until: number; start: () => ReturnType<FilesDb["rpc"]> },
): Promise<Sent> {
  // Again, three rounds at most: a shop whose folders are not made yet gets
  // them first; a ready row that turns out to have a problem makes way for a
  // new one; a send that another one overtook takes that one's row; a folder
  // of ours that the shop put into the bin or deleted is made anew.
  // The connection is checked once in a send at the most: never round and
  // round.
  let checked = false;
  const checkOnce = async () => {
    if (checked) return false;
    checked = true;
    await runDriveChecks(config, capped, serverDb, { tenantId, until: Math.min(until, Date.now() + 8_000) });
    return true;
  };
  /** The row of the round before, while it is still "being checked". */
  let unfinished: string | undefined;
  for (let round = 0; round < 3; round += 1) {
    // The time is up between two rounds: the first one's row is being checked.
    if (unfinished && Date.now() >= until) return { ok: false, reason: "no_answer", fileId: unfinished, checking: true };
    const started = await start();
    if (started.error && unfinished && Date.now() >= until) return { ok: false, reason: "no_answer", fileId: unfinished, checking: true };
    if (started.error) return { ok: false, reason: isOrderTryAgain(started.error) ? "try_again" : "failed" };
    const row = (started.data ?? {}) as Row;
    if (row.ok !== true) {
      if (row.reason === "no_folder" && (await checkOnce())) continue;
      if (row.reason === "customer_merged" && typeof row.customer_id === "string")
        return { ok: false, reason: "customer_merged", customerId: row.customer_id, customerName: text(row.customer_name) };
      switch (row.reason) {
        case "not_allowed":
        case "bad_input":
        case "not_found":
        case "customer_deleted":
        case "not_connected":
        case "try_again":
          return { ok: false, reason: row.reason };
        case "no_folder":
          return { ok: false, reason: "no_answer" };
        default:
          return { ok: false, reason: "failed" };
      }
    }
    const fileId = text(row.file_id);
    const token = text(row.token);
    const folderId = text(row.folder_id);
    const rootFolderId = text(row.root_folder_id);
    if (!fileId || !token || !folderId) return { ok: false, reason: "failed" };

    unfinished = row.state === "uploading" ? fileId : undefined;
    /** Nothing more can be said now. A row being sent heals by itself: the file work asks Drive. */
    const noAnswer = (): Sent => ({ ok: false, reason: "no_answer", fileId, ...(unfinished ? { checking: true } : {}) });

    const session = await driveFor(config, capped, tenantId, token);
    if (!session.ok) return session.reason === "no_answer" ? noAnswer() : { ok: false, reason: "not_connected", fileId };
    const { api } = session;
    const finish = async (args: Record<string, unknown>) => {
      const done = await serverDb.rpc("finish_upload", { p_secret: config.dbSecret, p_file_id: fileId, ...args });
      return done.error ? null : ((done.data ?? {}) as Row);
    };

    // "If the row is ready, our server first asks Drive whether the file is
    // still there."
    if (row.state === "ready") {
      const known = text(row.drive_file_id);
      const held = known ? await api.get(known) : null;
      if (held?.ok) {
        const seen = await withItsFolders(api, held.value, folderId, rootFolderId);
        const told = await finish(seenInDrive(seen.file));
        if (!told || told.unsure === true) return noAnswer();
        if (told.state === "ready" && told.problem === null) return { ok: true, fileId };
        continue; // In the bin, or another file by now: the row has a problem; a new row.
      }
      if (held && held.reason === "not_found") {
        // Believed only with the answer of the top folder that file was
        // sent under; then a new row.
        if ((await askTopFolder(api, rootFolderId)) !== "readable") return noAnswer();
        const told = await finish({ p_outcome: "not_there", p_readable_root: rootFolderId });
        if (!told || told.changed !== true) return noAnswer();
        continue;
      }
      return noAnswer();
    }
    if (row.state !== "uploading") return { ok: false, reason: "failed" };

    // The reserved id, noted before the send.
    let driveFileId = text(row.drive_file_id);
    if (!driveFileId) {
      const reserved = await api.reserveId();
      if (!reserved.ok) return noAnswer();
      const noted = await serverDb.rpc("set_drive_id", {
        p_secret: config.dbSecret,
        p_file_id: fileId,
        p_drive_file_id: reserved.value,
      });
      const answer = (noted.data ?? {}) as Row;
      // Another send of this photo was faster and has arrived: the start
      // finds its ready row now, and Drive is asked about that one.
      if (!noted.error && answer.reason === "not_uploading" && answer.state === "ready") {
        unfinished = undefined;
        continue;
      }
      const stands = text(answer.drive_file_id);
      if (noted.error) return noAnswer();
      if (!stands) return { ok: false, reason: "failed", fileId };
      driveFileId = stands;
    }

    const upload = await api.upload({
      id: driveFileId,
      name,
      mime,
      folderId,
      bytes,
      labels: { mw_file: fileId },
    });
    let held: DriveFile | null = upload.ok ? upload.value : null;
    if (!upload.ok) {
      if (upload.reason === "full") return { ok: false, reason: "drive_full", fileId };
      // 404 to a send: our folder is gone. The check makes it anew, and the
      // send goes round once more, into the new one.
      if (upload.reason === "not_found" && (await checkOnce())) continue;
      // 409: a send of this photo already put the file there.
      if (upload.reason !== "conflict") return noAnswer();
      const there = await api.get(driveFileId);
      if (!there.ok) return noAnswer();
      held = there.value;
    }

    // Drive's own answer to the upload may leave the size, the checksum,
    // the folders or the type out: it is asked once more. Still not all:
    // "no answer yet". The photo stays in Drive and "being checked"; the
    // file work asks again.
    if (!saysAll(held!)) {
      const asked = await api.get(driveFileId);
      if (!asked.ok || !saysAll(asked.value)) return noAnswer();
      held = asked.value;
    }
    held = (await withItsFolders(api, held!, folderId, rootFolderId)).file;
    const told = await finish(seenInDrive(held));
    if (!told || told.unsure === true) return noAnswer();
    if (told.state === "ready") return { ok: true, fileId };
    if (told.remove === true) {
      unfinished = undefined;
      await removeNow(config, serverDb, api, fileId, driveFileId, rootFolderId);
      // It arrived in the bin: our folder lies there. The same, once.
      if (told.delete_reason === "checks_failed" && held.trashed === true && (await checkOnce())) continue;
      return { ok: false, reason: told.delete_reason === "checks_failed" ? "checks_failed" : "deleted", fileId };
    }
    return { ok: false, reason: "failed", fileId };
  }
  return { ok: false, reason: "try_again" };
}
