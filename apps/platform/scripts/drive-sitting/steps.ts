import { createHash, randomBytes } from "node:crypto";
import { drive, type DriveFile, type DriveResult } from "../../lib/files/drive.ts";
import type { Fetch } from "../../lib/files/google.ts";

/** No file of ours is larger (lib/files/sniff.ts): a download here reads no more. */
const MAX_FILE_BYTES = 4 * 1024 * 1024;

/**
 * The questions of the sitting with Mark's test account (the building plan,
 * revision 2, section 11), each as one step against Google's real Drive,
 * through the app's own code (lib/files/drive.ts). scripts/drive-sitting.mts
 * serves them as one button per question.
 *
 * What a step answers is only yes or no, numbers and our own words (a
 * DriveFailure, an HTTP status): never a token, an id, a name or anything
 * Google wrote. safe() holds every answer to that before it is shown or
 * written to the results file.
 */
export type Plain = boolean | number | string | null;
export type Result = Record<string, Plain>;

const WORDS = new Set([
  "ok", "not_found", "no_answer", "unauthorized", "full", "conflict", "refused", "revoked",
  "blocked_by_admin", "bad_identity", "no_drive_access", "no_refresh_token", "not_asked", "not_connected",
]);

/** Booleans, whole or rounded numbers, null and our own words; anything else becomes "hidden". */
export function safe(result: Record<string, unknown>): Result {
  const out: Result = {};
  for (const [key, value] of Object.entries(result)) {
    if (!/^[a-z0-9_]{1,60}$/.test(key)) continue;
    if (typeof value === "boolean" || value === null) out[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) out[key] = Math.round(value);
    else if (typeof value === "string" && WORDS.has(value)) out[key] = value;
    else out[key] = "hidden";
  }
  return out;
}

/** What the sitting keeps between buttons, in this process's memory only. */
export type Sitting = {
  fetch: Fetch;
  accessToken: string | null;
  /** Everything the sitting made, to remove at the end. */
  made: string[];
  folderId: string | null;
  fileId: string | null;
  fileSha: string | null;
  movedFolderId: string | null;
  /** The HTTP status of the last answer from Google (0: none). */
  lastStatus: number;
};

export function newSitting(fetcher: Fetch): Sitting {
  const sitting: Sitting = {
    fetch: fetcher,
    accessToken: null,
    made: [],
    folderId: null,
    fileId: null,
    fileSha: null,
    movedFolderId: null,
    lastStatus: 0,
  };
  // Every call notes its status, so a step can say "Drive answered 403".
  const watched: Fetch = async (input, init) => {
    sitting.lastStatus = 0;
    const response = await fetcher(input, init);
    sitting.lastStatus = response.status;
    return response;
  };
  sitting.fetch = watched;
  return sitting;
}

const word = <T>(result: DriveResult<T>) => (result.ok ? "ok" : result.reason);
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A small made-up JPEG-like file: random bytes behind a JPEG's first bytes. No picture of anything. */
export const madeUpPhoto = (size: number) =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(Math.max(0, size - 4))]);

const api = (s: Sitting) => drive(s.fetch, s.accessToken ?? "");

/** One field of a file that lib/files/drive.ts does not read, straight from Drive. */
async function rawFile(s: Sitting, id: string, fields: string): Promise<Record<string, unknown> | null> {
  try {
    const response = await s.fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?fields=${fields}`,
      { headers: { authorization: `Bearer ${s.accessToken}` }, cache: "no-store", signal: AbortSignal.timeout(8000) },
    );
    if (!response.ok) return null;
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Into the bin or out of it, as the shop would do it in Drive. */
async function setBinned(s: Sitting, id: string, on: boolean): Promise<boolean> {
  try {
    const response = await s.fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?fields=id`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${s.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ trashed: on }),
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Question 1: reserved id, folder and labels in one request; a second one refused with 409? */
export async function oneRequest(s: Sitting): Promise<Result> {
  if (!s.accessToken) return safe({ connected: false });
  const d = api(s);
  const folder = await d.createFolder("Mango Works sitting (delete me)");
  if (!folder.ok) return safe({ folder_made: false, folder_answer: folder.reason, status: s.lastStatus });
  s.folderId = folder.value;
  s.made.push(folder.value);

  const reserved = await d.reserveId();
  if (!reserved.ok) return safe({ folder_made: true, id_reserved: false, reserve_answer: reserved.reason, status: s.lastStatus });
  const bytes = madeUpPhoto(200_000);
  const send = () =>
    d.upload({
      id: reserved.value,
      name: "2026-12-24 passport.jpg",
      mime: "image/jpeg",
      folderId: folder.value,
      bytes,
      labels: { mw_file: "sitting-1" },
    });
  const first = await send();
  const firstStatus = s.lastStatus;
  if (first.ok) {
    s.fileId = first.value.id;
    s.fileSha = sha256(bytes);
    s.made.push(first.value.id);
  }
  const labels = first.ok ? await rawFile(s, reserved.value, "appProperties") : null;
  const second = await send();
  const secondStatus = s.lastStatus;
  return safe({
    folder_made: true,
    id_reserved: true,
    first_send: word(first),
    first_status: firstStatus,
    got_the_reserved_id: first.ok && first.value.id === reserved.value,
    in_the_folder: first.ok && first.value.parents.includes(folder.value),
    label_kept: (labels?.appProperties as Record<string, unknown> | undefined)?.mw_file === "sitting-1",
    second_send: word(second),
    second_status: secondStatus,
    second_refused_with_409: !second.ok && second.reason === "conflict" && secondStatus === 409,
  });
}

/** Question 2: does Drive give the checksum, and "in the bin" for a file in a binned folder? */
export async function checksumAndBin(s: Sitting): Promise<Result> {
  if (!s.accessToken) return safe({ connected: false });
  if (!s.fileId || !s.folderId) return safe({ question_1_first: true });
  const d = api(s);
  const before = await d.get(s.fileId);
  const binned = await setBinned(s, s.folderId, true);
  const inBin = binned ? await d.get(s.fileId) : null;
  const own = binned ? await rawFile(s, s.fileId, "trashed,explicitlyTrashed") : null;
  const folder = binned ? await d.get(s.folderId) : null;
  const restored = binned ? await setBinned(s, s.folderId, false) : false;
  const after = restored ? await d.get(s.fileId) : null;
  const file = (r: DriveResult<DriveFile> | null) => (r?.ok ? r.value : null);
  return safe({
    read: word(before),
    checksum_given: file(before)?.sha256 !== null && file(before)?.sha256 !== undefined,
    checksum_is_ours: file(before)?.sha256 === s.fileSha,
    size_given: typeof file(before)?.size === "number",
    folder_binned: binned,
    file_in_binned_folder_read: inBin ? word(inBin) : "not_asked",
    file_says_in_the_bin: file(inBin)?.trashed === true,
    file_says_binned_by_itself: own?.explicitlyTrashed === true,
    folder_says_in_the_bin: file(folder)?.trashed === true,
    folder_restored: restored,
    file_out_of_the_bin_again: file(after)?.trashed === false,
  });
}

/** Question 3, between: access was removed at Google. What does Drive answer with the token we still hold? */
export async function afterRemoval(s: Sitting, refresh: () => Promise<string>): Promise<Result> {
  if (!s.accessToken) return safe({ connected: false });
  if (!s.fileId) return safe({ question_1_first: true });
  const read = await api(s).get(s.fileId);
  const readStatus = s.lastStatus;
  const refreshed = await refresh();
  return safe({
    old_access_token_read: word(read),
    old_access_token_status: readStatus,
    refresh_answer: refreshed,
    refresh_status: s.lastStatus,
  });
}

/** Question 3, after reconnecting: does the old file open? */
export async function oldFileOpens(s: Sitting, sameAccount: boolean): Promise<Result> {
  if (!s.accessToken) return safe({ connected: false });
  if (!s.fileId) return safe({ question_1_first: true });
  const d = api(s);
  const read = await d.get(s.fileId);
  const readStatus = s.lastStatus;
  const bytes = await d.download(s.fileId, MAX_FILE_BYTES);
  return safe({
    same_account: sameAccount,
    old_file_read: word(read),
    old_file_status: readStatus,
    old_file_opens: word(bytes),
    open_status: s.lastStatus,
    bytes_are_ours: bytes.ok && sha256(bytes.value) === s.fileSha,
  });
}

/** Question 4, first: a folder for Mark to rename and move in Drive. */
export async function folderToMove(s: Sitting): Promise<Result> {
  if (!s.accessToken) return safe({ connected: false });
  const made = await api(s).createFolder("Mango Works sitting: rename me and move me");
  if (made.ok) {
    s.movedFolderId = made.value;
    s.made.push(made.value);
  }
  return safe({ folder_made: made.ok, answer: word(made), status: s.lastStatus });
}

/** Question 4, then: does sending into the renamed and moved folder still work? */
export async function sendAfterMove(s: Sitting): Promise<Result> {
  if (!s.accessToken) return safe({ connected: false });
  if (!s.movedFolderId) return safe({ make_the_folder_first: true });
  const d = api(s);
  const now = await rawFile(s, s.movedFolderId, "name,parents,trashed");
  const reserved = await d.reserveId();
  if (!reserved.ok) return safe({ id_reserved: false, answer: reserved.reason });
  const sent = await d.upload({
    id: reserved.value,
    name: "2026-12-24 licence.jpg",
    mime: "image/jpeg",
    folderId: s.movedFolderId,
    bytes: madeUpPhoto(100_000),
    labels: { mw_file: "sitting-4" },
  });
  if (sent.ok) s.made.push(sent.value.id);
  return safe({
    folder_read: now !== null,
    folder_renamed: now !== null && now.name !== "Mango Works sitting: rename me and move me",
    folder_in_another_folder: Array.isArray(now?.parents) && now.parents.length > 0,
    folder_in_the_bin: now?.trashed === true,
    send: word(sent),
    status: s.lastStatus,
    landed_in_that_folder: sent.ok && sent.value.parents.includes(s.movedFolderId),
  });
}

/** Question 5: how long do one upload and one view take? Milliseconds, three of each size. */
export async function timings(s: Sitting, sizes = [300_000, 1_500_000, 4_000_000], rounds = 3): Promise<Result> {
  if (!s.accessToken) return safe({ connected: false });
  const d = api(s);
  const folder = s.folderId ?? undefined;
  const out: Record<string, unknown> = {};
  for (const size of sizes) {
    const label = `${Math.round(size / 1000)}kb`;
    const reserve: number[] = [];
    const up: number[] = [];
    const view: number[] = [];
    let failed = 0;
    for (let round = 0; round < rounds; round += 1) {
      let at = performance.now();
      const reserved = await d.reserveId();
      reserve.push(performance.now() - at);
      if (!reserved.ok || !folder) {
        failed += 1;
        continue;
      }
      at = performance.now();
      const sent = await d.upload({
        id: reserved.value,
        name: "2026-12-24 timing.jpg",
        mime: "image/jpeg",
        folderId: folder,
        bytes: madeUpPhoto(size),
        labels: { mw_file: "sitting-5" },
      });
      up.push(performance.now() - at);
      if (!sent.ok) {
        failed += 1;
        continue;
      }
      s.made.push(sent.value.id);
      at = performance.now();
      const got = await d.download(sent.value.id, MAX_FILE_BYTES);
      view.push(performance.now() - at);
      if (!got.ok) failed += 1;
    }
    const middle = (list: number[]) => (list.length ? [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] : null);
    out[`reserve_ms_${label}`] = middle(reserve);
    out[`upload_ms_${label}`] = middle(up);
    out[`upload_slowest_ms_${label}`] = up.length ? Math.max(...up) : null;
    out[`view_ms_${label}`] = middle(view);
    out[`view_slowest_ms_${label}`] = view.length ? Math.max(...view) : null;
    out[`failed_${label}`] = failed;
  }
  out.question_1_first = !folder;
  return safe(out);
}

/** The end: everything the sitting made is deleted for good, and Drive is asked once more. */
export async function cleanUp(s: Sitting): Promise<Result> {
  if (!s.accessToken) return safe({ connected: false });
  const d = api(s);
  let removed = 0;
  let already_gone = 0;
  let failed = 0;
  // Files before their folders.
  for (const id of [...s.made].reverse()) {
    const done = await d.remove(id);
    if (done.ok) removed += 1;
    else if (done.reason === "not_found") already_gone += 1;
    else failed += 1;
  }
  const gone = s.fileId ? await d.get(s.fileId) : null;
  s.made = [];
  return safe({
    removed,
    already_gone,
    failed,
    removed_file_then_reads: gone ? word(gone) : "not_asked",
    removed_file_status: gone ? s.lastStatus : 0,
  });
}

/**
 * Question 6 (added 24 Dec 2026): does Drive accept a send under an id whose
 * file was deleted? If it does, a second send of a photo that is still on
 * its way can bring a deleted passport back; the database therefore closes
 * no row until 5 minutes after its last send, whatever the answer is here.
 */
export async function sendUnderDeletedId(s: Sitting): Promise<Result> {
  if (!s.accessToken) return safe({ connected: false });
  if (!s.folderId) return safe({ connected: true, needs_question_1: true });
  const d = api(s);
  const reserved = await d.reserveId();
  if (!reserved.ok) return safe({ id_reserved: false, reserve_answer: reserved.reason, status: s.lastStatus });
  const send = () =>
    d.upload({
      id: reserved.value,
      name: "2026-12-24 passport.jpg",
      mime: "image/jpeg",
      folderId: s.folderId!,
      bytes: madeUpPhoto(50_000),
      labels: { mw_file: "sitting-6" },
    });
  const first = await send();
  if (!first.ok) return safe({ first_send: first.reason, status: s.lastStatus });
  const removed = await d.remove(reserved.value);
  if (!removed.ok) {
    s.made.push(reserved.value);
    return safe({ first_send: "ok", removed: removed.reason, status: s.lastStatus });
  }
  const second = await send();
  const secondStatus = s.lastStatus;
  let left = false;
  if (second.ok) {
    const again = await d.remove(reserved.value);
    left = !again.ok;
    if (left) s.made.push(reserved.value);
  }
  return safe({
    first_send: "ok",
    removed: "ok",
    second_send: word(second),
    second_status: secondStatus,
    drive_accepts_a_deleted_id: second.ok,
    left_behind: left,
  });
}

/**
 * Question 3c (the review of 24 Dec 2026): after the access was removed at
 * Google and given again, do the folder the app made before and a file in
 * it answer 200 or 404? If Google answers 404 for them although they are
 * still in the Drive, a 404 for a file says nothing once its top folder is
 * gone: the app then never calls such a file deleted (it stays under "Still
 * to delete" until somebody says "I deleted it in Drive myself").
 */
export async function oldFolderAndFile(s: Sitting, sameAccount: boolean): Promise<Result> {
  if (!s.accessToken) return safe({ connected: false });
  if (!s.folderId || !s.fileId) return safe({ connected: true, needs_question_1: true });
  const d = api(s);
  const folder = await d.get(s.folderId);
  const folderStatus = s.lastStatus;
  const file = await d.get(s.fileId);
  const fileStatus = s.lastStatus;
  return safe({
    same_account: sameAccount,
    old_top_folder: word(folder),
    old_top_folder_status: folderStatus,
    old_top_folder_answers_200: folderStatus === 200,
    old_file: word(file),
    old_file_status: fileStatus,
    old_file_answers_200: fileStatus === 200,
  });
}

/**
 * Question 7: is the checksum in the upload's own answer every time? Ten
 * small made-up files, counted. Where it is missing the app asks Drive once
 * more, and never removes a photo for a checksum Drive has not said.
 */
export async function checksumEveryTime(s: Sitting, uploads = 10): Promise<Result> {
  if (!s.accessToken) return safe({ connected: false });
  if (!s.folderId) return safe({ connected: true, needs_question_1: true });
  const d = api(s);
  let sent = 0;
  let withChecksum = 0;
  let right = 0;
  let withSize = 0;
  for (let i = 0; i < uploads; i += 1) {
    const reserved = await d.reserveId();
    if (!reserved.ok) continue;
    const bytes = madeUpPhoto(20_000);
    const done = await d.upload({
      id: reserved.value,
      name: "2026-12-24 passport.jpg",
      mime: "image/jpeg",
      folderId: s.folderId,
      bytes,
      labels: { mw_file: `sitting-7-${i}` },
    });
    if (!done.ok) continue;
    s.made.push(reserved.value);
    sent += 1;
    if (done.value.sha256 !== null) withChecksum += 1;
    if (done.value.sha256 === sha256(bytes)) right += 1;
    if (done.value.size !== null) withSize += 1;
  }
  return safe({
    uploads,
    sent,
    checksum_in_answer: withChecksum,
    checksum_right: right,
    size_in_answer: withSize,
    every_time: sent === uploads && right === uploads,
  });
}

/**
 * Question 8: what does an upload into a folder that was deleted answer?
 * The app sends a photo into the folder noted on its row; if that folder is
 * gone, the photo must not land somewhere else without a word.
 */
export async function uploadIntoDeletedFolder(s: Sitting): Promise<Result> {
  if (!s.accessToken) return safe({ connected: false });
  const d = api(s);
  const folder = await d.createFolder("Mango Works sitting (deleted folder)");
  if (!folder.ok) return safe({ folder_made: false, folder_answer: folder.reason, status: s.lastStatus });
  const removed = await d.remove(folder.value);
  if (!removed.ok) {
    s.made.push(folder.value);
    return safe({ folder_made: true, folder_deleted: removed.reason, status: s.lastStatus });
  }
  const reserved = await d.reserveId();
  if (!reserved.ok) return safe({ folder_made: true, folder_deleted: "ok", id_reserved: false, status: s.lastStatus });
  const sent = await d.upload({
    id: reserved.value,
    name: "2026-12-24 passport.jpg",
    mime: "image/jpeg",
    folderId: folder.value,
    bytes: madeUpPhoto(20_000),
    labels: { mw_file: "sitting-8" },
  });
  const status = s.lastStatus;
  let left = false;
  if (sent.ok) {
    const again = await d.remove(reserved.value);
    left = !again.ok;
    if (left) s.made.push(reserved.value);
  }
  return safe({
    folder_made: true,
    folder_deleted: "ok",
    upload: word(sent),
    upload_status: status,
    a_file_was_made: sent.ok,
    left_behind: left,
  });
}

/**
 * Question 9: does a code used twice kill the first token? Google's return
 * is exchanged once, as always, and then once more with the same code. Then
 * the tokens of the FIRST exchange are tried: one call to Drive with its
 * access token, and one refresh with its refresh token.
 *
 * `first` is what the first exchange gave, for the page to go on with (in
 * memory only); the result holds no token.
 */
type Exchanged = { ok: true; refreshToken: string; accessToken: string } | { ok: false; reason: string };
export async function codeUsedTwice<E extends Exchanged>(
  s: Sitting,
  exchange: () => Promise<E>,
  refresh: (refreshToken: string) => Promise<{ ok: boolean }>,
): Promise<{ result: Result; first: Extract<E, { ok: true }> | null }> {
  const first = await exchange();
  if (!first.ok) return { result: safe({ first_exchange: first.reason, status: s.lastStatus }), first: null };
  const second = await exchange();
  const secondStatus = s.lastStatus;
  s.accessToken = first.accessToken;
  const read = await api(s).reserveId();
  const readStatus = s.lastStatus;
  const again = await refresh(first.refreshToken);
  const refreshStatus = s.lastStatus;
  return {
    result: safe({
      first_exchange: "ok",
      second_exchange: second.ok ? "ok" : second.reason,
      second_status: secondStatus,
      first_access_token_works_after: read.ok,
      first_access_status: readStatus,
      first_refresh_token_works_after: again.ok,
      refresh_status: refreshStatus,
      a_code_used_twice_kills_the_first_token: !read.ok || !again.ok,
    }),
    first: first as Extract<E, { ok: true }>,
  };
}
